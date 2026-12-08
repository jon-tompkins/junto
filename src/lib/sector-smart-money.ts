import { getSupabase } from '@/lib/db/client';
import { isOpenCallFresh } from '@/lib/position-freshness';
import { canonicalTicker, isScoredInstrument } from '@/lib/instruments';
import { equitySectorFallback, isEquityDespiteCrypto } from '@/lib/prices';
import { isCryptoTicker } from '@/lib/trading/asset';

/**
 * Sector smart-money juntos: system-owned juntos whose member list is re-ranked
 * weekly from each source's track record *inside that sector* (like the HL top
 * traders roster, but for tracked X accounts).
 *
 * Score per (source, sector):
 *   - closed scored calls (win/loss) with alpha, non-reaction → weight 1
 *   - open positions marked to market (mark_alpha_pct), non-reaction, restated within the smart-money freshness window → weight 0.5
 *   - alpha is already vs the asset's benchmark (SPY for equities, BTC for crypto)
 *   - each call's alpha clamped to ±100 so one moonshot can't carry a list
 *   - score = Σ w·α / (Σ w + SHRINK) — shrinks thin records toward 0
 * Gates: effective calls ≥ minEffective, closed ≥ minClosed, profit factor ≥ minPf,
 * reaction share < maxReactionShare, score > 0, not a reporter.
 * Rotation (hysteresis): newcomers enter only at rank ≤ enterRank; incumbents stay
 * while they still pass gates and rank ≤ keepRank. Max size = enterRank.
 */

export const SECTOR_SM = {
  shrink: 6,
  clamp: 100,
  minEffective: 8,
  minClosed: 4,
  minPf: 1.2,
  maxReactionShare: 0.4,
  enterRank: 8,
  keepRank: 15,
  minRoster: 3,
} as const;

export interface SectorJuntoDef {
  key: string;
  sector: string; // resolved sector label (see resolveSector)
  juntoId: string;
  name: string;
}

/** Virtual sector: any resolved sector except Crypto (stocks + sector ETFs). */
export const EQUITY = 'Equity';

// Owner = myjunto admin account (same as the HL roster junto).
export const SECTOR_JUNTO_OWNER = '8a456f2a-113c-4243-8714-e35c190a1d82';

export const SECTOR_JUNTOS: SectorJuntoDef[] = [
  { key: 'crypto', sector: 'Crypto', juntoId: 'cfb4aefd-6b0b-4f0f-9d4c-3c1a9e6f2a01', name: 'Crypto Smart Money' },
  { key: 'tech', sector: 'Technology', juntoId: 'cfb4aefd-6b0b-4f0f-9d4c-3c1a9e6f2a02', name: 'Tech Smart Money' },
  { key: 'biotech', sector: 'Health Care', juntoId: 'cfb4aefd-6b0b-4f0f-9d4c-3c1a9e6f2a03', name: 'Biotech Smart Money' },
  // Cross-sector stock pickers (every non-crypto sector) — feeds the Alpaca paper mandate.
  { key: 'equity', sector: EQUITY, juntoId: 'cfb4aefd-6b0b-4f0f-9d4c-3c1a9e6f2a04', name: 'Equity Smart Money' },
];

// Theme words / ETFs that have no ticker_technicals sector row.
const THEME_SECTOR: Record<string, string> = {
  SEMICONDUCTORS: 'Technology', SMH: 'Technology', SOXX: 'Technology', SOXL: 'Technology', SOXS: 'Technology',
  IGV: 'Technology', XLK: 'Technology', AI: 'Technology', ANTHROPIC: 'Technology', OPENAI: 'Technology',
  'DATA CENTERS': 'Technology', CYBERSECURITY: 'Technology', ROBOTICS: 'Technology', DRAM: 'Technology',
  'SK HYNIX': 'Technology', TQQQ: 'Technology', SQQQ: 'Technology',
  CRYPTO: 'Crypto', ALTCOINS: 'Crypto', DEFI: 'Crypto', STABLECOINS: 'Crypto', IBIT: 'Crypto', FBTC: 'Crypto',
  ETHA: 'Crypto', BITCOIN: 'Crypto', ETHEREUM: 'Crypto',
  // Crypto equities (COIN, MSTR, CRCL…) deliberately stay in their equity sector:
  // they're scored vs SPY and pull stock traders into the crypto list.
  BIOTECH: 'Health Care', XBI: 'Health Care', IBB: 'Health Care', LABU: 'Health Care', XLV: 'Health Care',
  PHARMA: 'Health Care',
  // Coin/stock symbol collisions where the stock is what accounts actually trade.
  STX: 'Technology', // Seagate, not Stacks (technicals currently tags it Crypto)
};

const CRYPTO_MAJORS = new Set(['BTC', 'ETH', 'SOL', 'HYPE', 'XRP', 'DOGE', 'BNB']);

export function resolveSector(ticker: string, techSector: Map<string, string>): string | null {
  const t = canonicalTicker(ticker || '');
  if (!t) return null;
  // ANT's cached profile can still say Crypto (the Aragon token). That tag is
  // not the equity's sector. A real equity sector from a later refresh wins.
  if (isEquityDespiteCrypto(t)) {
    const stored = techSector.get(t);
    if (stored && stored !== 'Crypto') return stored;
    const fallback = equitySectorFallback(t);
    if (fallback) return fallback;
  }
  if (THEME_SECTOR[t]) return THEME_SECTOR[t];
  const eq = techSector.get(t);
  if (isCryptoTicker(t)) {
    // Coin symbols that are also stock tickers (STX = Seagate, LINK, DOT, OP…):
    // if we have an equity sector row, trust it unless it's an unambiguous major.
    if (eq && !CRYPTO_MAJORS.has(t)) return eq;
    return 'Crypto';
  }
  return eq ?? null;
}

export interface SectorScore {
  source_id: string;
  handle: string;
  sector: string;
  effective: number;
  closed: number;
  open: number;
  avg_alpha_pct: number;
  score: number;
  profit_factor: number | null;
  hit_rate: number;
  reaction_share: number;
  passes: boolean;
  fail_reason: string | null;
}

async function fetchAll<T>(build: () => any): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw error;
    out.push(...((data ?? []) as T[]));
    if ((data ?? []).length < 1000) break;
  }
  return out;
}

/** Score every non-reporter source in each requested sector. Sorted best-first, passing first. */
export async function scoreSectors(sectors: string[]): Promise<Map<string, SectorScore[]>> {
  const supabase = getSupabase();
  const [tech, outcomes, positions, sources] = await Promise.all([
    fetchAll<{ ticker: string; sector: string | null }>(() => supabase.from('ticker_technicals').select('ticker, sector')),
    fetchAll<{ source_id: string; ticker: string; outcome: string; alpha_pct: number | null; is_reaction: boolean | null; entry_date: string | null }>(() =>
      supabase.from('source_call_outcomes').select('source_id, ticker, outcome, alpha_pct, is_reaction, entry_date')),
    fetchAll<{ source_id: string; ticker: string; mark_alpha_pct: number | null; is_reaction: boolean | null; last_mentioned: string | null; since: string | null }>(() =>
      supabase.from('source_positions').select('source_id, ticker, mark_alpha_pct, is_reaction, last_mentioned, since')),
    fetchAll<{ id: string; handle_or_url: string | null; is_reporter: boolean | null; type: string | null }>(() =>
      supabase.from('sources').select('id, handle_or_url, is_reporter, type')),
  ]);
  const techSector = new Map<string, string>();
  for (const r of tech) if (r.sector) techSector.set(r.ticker.toUpperCase(), r.sector);
  const meta = new Map(sources.map((s) => [s.id, s]));
  const wanted = new Set(sectors);

  type Agg = { calls: { w: number; a: number }[]; scored: number; reactions: number; closed: number; open: number };
  const agg = new Map<string, Agg>(); // key = sector|source
  const get = (sector: string, id: string) => {
    const k = `${sector}|${id}`;
    let a = agg.get(k);
    if (!a) { a = { calls: [], scored: 0, reactions: 0, closed: 0, open: 0 }; agg.set(k, a); }
    return a;
  };
  const clamp = (x: number) => Math.max(-SECTOR_SM.clamp, Math.min(SECTOR_SM.clamp, x));
  // A call counts toward its own sector and, for non-crypto names, the virtual Equity bucket.
  const bucketsFor = (ticker: string): string[] => {
    const sector = resolveSector(ticker, techSector);
    if (!sector) return [];
    const b: string[] = [];
    if (wanted.has(sector)) b.push(sector);
    if (sector !== 'Crypto' && wanted.has(EQUITY)) b.push(EQUITY);
    return b;
  };

  for (const o of outcomes) {
    if (!isScoredInstrument(o.ticker, o.entry_date)) continue;
    if (o.outcome !== 'win' && o.outcome !== 'loss') continue;
    for (const sector of bucketsFor(o.ticker)) {
      const a = get(sector, o.source_id);
      a.scored += 1;
      if (o.is_reaction) { a.reactions += 1; continue; }
      if (o.alpha_pct == null) continue;
      a.calls.push({ w: 1, a: clamp(Number(o.alpha_pct)) });
      a.closed += 1;
    }
  }
  for (const p of positions) {
    // Same freshness rule as the SMART_MONEY badge: a silent open call is not a live book.
    // Pre-listing and still-private calls are not a book either.
    if (!isScoredInstrument(p.ticker, p.since)) continue;
    if (p.is_reaction !== false || p.mark_alpha_pct == null || !isOpenCallFresh(p)) continue;
    for (const sector of bucketsFor(p.ticker)) {
      const a = get(sector, p.source_id);
      a.calls.push({ w: 0.5, a: clamp(Number(p.mark_alpha_pct)) });
      a.open += 1;
    }
  }

  const out = new Map<string, SectorScore[]>(sectors.map((s) => [s, []]));
  for (const [k, a] of agg) {
    const [sector, source_id] = k.split('|');
    const m = meta.get(source_id);
    if (!m?.handle_or_url || m.is_reporter) continue;
    if (m.type === 'hyperliquid_wallet') continue;
    const effective = a.calls.reduce((t, c) => t + c.w, 0);
    if (effective === 0) continue;
    let sum = 0, gain = 0, loss = 0, winW = 0;
    for (const c of a.calls) {
      sum += c.w * c.a;
      if (c.a > 0) { gain += c.w * c.a; winW += c.w; } else if (c.a < 0) loss -= c.w * c.a;
    }
    const score = sum / (effective + SECTOR_SM.shrink);
    const profit_factor = loss ? gain / loss : null;
    const reaction_share = a.scored ? a.reactions / a.scored : 0;
    let fail_reason: string | null = null;
    if (effective < SECTOR_SM.minEffective) fail_reason = `thin sample (${effective.toFixed(1)} calls)`;
    else if (a.closed < SECTOR_SM.minClosed) fail_reason = `only ${a.closed} closed calls`;
    else if (score <= 0) fail_reason = 'negative alpha';
    else if ((profit_factor ?? Infinity) < SECTOR_SM.minPf) fail_reason = `profit factor ${profit_factor!.toFixed(2)}`;
    else if (reaction_share >= SECTOR_SM.maxReactionShare) fail_reason = `${Math.round(reaction_share * 100)}% reaction calls`;
    out.get(sector)!.push({
      source_id, handle: m.handle_or_url, sector, effective, closed: a.closed, open: a.open,
      avg_alpha_pct: sum / effective, score, profit_factor, hit_rate: winW / effective, reaction_share,
      passes: fail_reason == null, fail_reason,
    });
  }
  for (const rows of out.values()) rows.sort((x, y) => Number(y.passes) - Number(x.passes) || y.score - x.score);
  return out;
}

export interface RotationResult {
  key: string;
  name: string;
  juntoId: string;
  roster: SectorScore[];
  added: SectorScore[];
  kept: SectorScore[];
  removed: Array<{ source_id: string; handle: string; reason: string }>;
  applied: boolean;
  error?: string;
}

async function currentMembers(juntoId: string): Promise<Map<string, string>> {
  const { data, error } = await getSupabase().from('junto_sources').select('id, source_id').eq('junto_id', juntoId);
  if (error) throw error;
  return new Map((data ?? []).map((r: { id: string; source_id: string }) => [r.source_id, r.id]));
}

/** Pure rotation step: incumbents kept while passing + rank ≤ keepRank, fill to enterRank from the top. */
export function rotate(ranked: SectorScore[], incumbents: Set<string>) {
  const passing = ranked.filter((r) => r.passes);
  const rankOf = new Map(passing.map((r, i) => [r.source_id, i + 1]));
  const kept = passing.filter((r) => incumbents.has(r.source_id) && rankOf.get(r.source_id)! <= SECTOR_SM.keepRank);
  const roster = [...kept];
  const added: SectorScore[] = [];
  for (const r of passing) {
    if (roster.length >= SECTOR_SM.enterRank) break;
    if (incumbents.has(r.source_id)) continue;
    if (rankOf.get(r.source_id)! > SECTOR_SM.enterRank) break;
    roster.push(r);
    added.push(r);
  }
  // If too many incumbents survive, trim the weakest so the list stays at enterRank.
  roster.sort((a, b) => b.score - a.score);
  const final = roster.slice(0, SECTOR_SM.enterRank);
  const finalIds = new Set(final.map((r) => r.source_id));
  const byId = new Map(ranked.map((r) => [r.source_id, r]));
  const removed = [...incumbents].filter((id) => !finalIds.has(id)).map((id) => {
    const r = byId.get(id);
    const rank = rankOf.get(id);
    const reason = !r ? 'no calls in sector' : !r.passes ? r.fail_reason! : rank && rank > SECTOR_SM.keepRank ? `fell to #${rank}` : 'bumped by stronger records';
    return { source_id: id, handle: r?.handle ?? id, reason };
  });
  return {
    roster: final,
    added: added.filter((r) => finalIds.has(r.source_id)),
    kept: final.filter((r) => incumbents.has(r.source_id)),
    removed,
  };
}

export async function rotateSectorJuntos(opts: { apply: boolean }): Promise<RotationResult[]> {
  const supabase = getSupabase();
  const scores = await scoreSectors(SECTOR_JUNTOS.map((d) => d.sector));
  const results: RotationResult[] = [];
  for (const def of SECTOR_JUNTOS) {
    const ranked = scores.get(def.sector) ?? [];
    const members = await currentMembers(def.juntoId);
    const r = rotate(ranked, new Set(members.keys()));
    // Fix handles for removed sources we didn't score (e.g. zero sector calls).
    const missing = r.removed.filter((x) => x.handle === x.source_id).map((x) => x.source_id);
    if (missing.length) {
      const { data } = await supabase.from('sources').select('id, handle_or_url').in('id', missing);
      const h = new Map((data ?? []).map((s: { id: string; handle_or_url: string }) => [s.id, s.handle_or_url]));
      for (const x of r.removed) x.handle = h.get(x.source_id) ?? x.handle;
    }
    const result: RotationResult = { key: def.key, name: def.name, juntoId: def.juntoId, ...r, applied: false };
    if (r.roster.length < SECTOR_SM.minRoster) {
      result.error = `only ${r.roster.length} sources passed — roster left unchanged`;
      results.push(result);
      continue;
    }
    if (opts.apply) {
      const adds = r.added.map((x) => ({ junto_id: def.juntoId, source_id: x.source_id }));
      if (adds.length) {
        const { error } = await supabase.from('junto_sources').insert(adds);
        if (error) throw error;
      }
      const dropIds = r.removed.map((x) => members.get(x.source_id)!).filter(Boolean);
      if (dropIds.length) {
        const { error } = await supabase.from('junto_sources').delete().in('id', dropIds);
        if (error) throw error;
      }
      const summary = r.roster.map((x) => '@' + x.handle).join(', ');
      await supabase.from('juntos').update({
        description: `${def.sector === 'Health Care' ? 'Biotech/health care' : def.sector === EQUITY ? 'Stock-picking' : def.sector} accounts with the best in-sector track record vs benchmark (closed calls + open marks, reaction calls excluded). Re-ranked weekly. Current: ${summary}`.slice(0, 1000),
        updated_at: new Date().toISOString(),
      }).eq('id', def.juntoId);
      result.applied = true;
    }
    results.push(result);
  }
  return results;
}

const pct = (x: number) => `${x > 0 ? '+' : ''}${x.toFixed(1)}%`;

export function formatRotationChangelog(results: RotationResult[], dry: boolean): string {
  const parts = [`**Weekly smart-money junto rotation**${dry ? ' (dry run)' : ''}`];
  for (const r of results) {
    parts.push(`\n__${r.name}__ — ${r.roster.length} members${r.error ? ` ⚠️ ${r.error}` : ''}`);
    for (const a of r.added) parts.push(`➕ @${a.handle} — avg α ${pct(a.avg_alpha_pct)} over ${a.effective.toFixed(1)} calls, PF ${a.profit_factor == null || a.profit_factor > 20 ? '20+' : a.profit_factor.toFixed(1)}`);
    for (const x of r.removed) parts.push(`➖ @${x.handle} — ${x.reason}`);
    if (!r.added.length && !r.removed.length) parts.push('no changes');
    if (r.kept.length) parts.push(`kept: ${r.kept.map((k) => '@' + k.handle).join(', ')}`);
  }
  return parts.join('\n').slice(0, 1990);
}
