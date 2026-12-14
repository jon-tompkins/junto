import { getSupabase } from '@/lib/db/client';
import { canonicalTicker } from '@/lib/instruments';
import { PODS } from '@/lib/pods';
import { SECTOR_JUNTOS } from '@/lib/sector-smart-money';
import { sharedCache } from '@/lib/shared-cache';
import { technicalsMismatch } from './class';
import type { Phase } from './phase';
import { BENCHMARKS } from './universe';
import { chartMatches, dispatchTape, homeEtfs, LIVE_DAYS, namesAgainst, readGroup, readOn, recentTurns, type AssetVotes, type DispatchTape, type GroupCall, type NameTech, type TapeRead, type TechLookup } from './group-tape';

export interface GroupDef {
  juntoId: string;
  label: string;
  kind: 'pod' | 'sector';
  podId?: number;
}

/** The juntos whose members are re-picked on a schedule: the pods and the sector smart-money lists. */
export const DYNAMIC_GROUPS: GroupDef[] = [
  ...SECTOR_JUNTOS.map((s) => ({ juntoId: s.juntoId, label: s.name, kind: 'sector' as const })),
  ...Object.entries(PODS.juntos ?? {}).map(([id, juntoId]) => ({
    juntoId,
    label: PODS.clusters[id] ?? `Pod ${id}`,
    kind: 'pod' as const,
    podId: Number(id),
  })),
];

export interface GroupTapeData {
  asOf: string | null;
  calls: Record<string, GroupCall[]>; // junto id -> members' live calls
  tech: TechLookup;
}

const PAGE = 1000; // PostgREST returns at most this many rows per request
const STALE_DAYS = 10; // a name the refresh stopped covering shouldn't report a phase

async function pageAll<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

const isoDaysAgo = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

interface TechLite {
  ticker: string; phase: Phase; prev_phase: Phase | null; phase_since: string | null; as_of: string;
  sector: string | null; sector_etf: string | null; industry_etf: string | null;
}

/** Live (restated within 30 days), non-reporter calls of each junto's members, plus the phases they map to. */
export async function loadGroupTape(juntoIds: string[]): Promise<GroupTapeData> {
  const supabase = getSupabase();
  const members = await pageAll<{ junto_id: string; source_id: string }>((a, b) =>
    supabase.from('junto_sources').select('junto_id, source_id').in('junto_id', juntoIds).order('junto_id').order('source_id').range(a, b));
  const ids = [...new Set(members.map((m) => m.source_id))];
  if (!ids.length) return { asOf: null, calls: {}, tech: {} };

  const [sources, positions, techRows] = await Promise.all([
    pageAll<{ id: string; handle_or_url: string | null; is_reporter: boolean | null }>((a, b) =>
      supabase.from('sources').select('id, handle_or_url, is_reporter').in('id', ids).order('id').range(a, b)),
    pageAll<{ source_id: string; ticker: string; stance: string | null; conviction: number | null; asset_class: string | null }>((a, b) =>
      supabase.from('source_positions').select('source_id, ticker, stance, conviction, asset_class').in('source_id', ids)
        .gte('last_mentioned', isoDaysAgo(LIVE_DAYS)).order('source_id').order('ticker').range(a, b)),
    pageAll<TechLite>((a, b) =>
      supabase.from('ticker_technicals').select('ticker, phase, prev_phase, phase_since, as_of, sector, sector_etf, industry_etf')
        .gte('as_of', isoDaysAgo(STALE_DAYS)).order('ticker').range(a, b)),
  ]);

  const all = new Map(techRows.filter((r) => !technicalsMismatch(r.ticker, r)).map((r) => [r.ticker, r]));
  const handle = new Map(sources.filter((s) => !s.is_reporter && s.handle_or_url).map((s) => [s.id, s.handle_or_url!.replace(/^@/, '')]));
  const lookup = (t: string): NameTech | undefined => {
    const r = all.get(t);
    return r && { phase: r.phase, prev: r.prev_phase, since: r.phase_since, sector: r.sector, sectorEtf: r.sector_etf, industryEtf: r.industry_etf };
  };
  const votes = new Map<string, AssetVotes>();
  for (const p of positions) {
    const t = canonicalTicker(p.ticker ?? '');
    const v = votes.get(t) ?? { equity: 0, crypto: 0 };
    if (p.asset_class === 'equity') v.equity++;
    if (p.asset_class === 'crypto') v.crypto++;
    votes.set(t, v);
  }
  const bySource = new Map<string, GroupCall[]>();
  const used = new Set<string>(BENCHMARKS.map((b) => b.ticker));
  for (const p of positions) {
    const h = handle.get(p.source_id);
    if (!h || !p.stance || !p.ticker) continue;
    const t = canonicalTicker(p.ticker);
    if (!chartMatches(t, p.asset_class, lookup(t), votes.get(t)!)) continue;
    used.add(t);
    bySource.set(p.source_id, [...(bySource.get(p.source_id) ?? []), { h, t, s: p.stance, c: p.conviction || 3 }]);
  }
  const calls: Record<string, GroupCall[]> = {};
  for (const m of members) (calls[m.junto_id] ??= []).push(...(bySource.get(m.source_id) ?? []));

  const tech: Record<string, NameTech> = {};
  for (const t of used) {
    const x = lookup(t);
    if (x) tech[t] = x;
  }
  return { asOf: all.get('SPY')?.as_of ?? null, calls, tech };
}

/** All pods + sector juntos at once, shared by /pods and every /sectors page. */
export const getDynamicGroupTape = sharedCache('dynamic-group-tape', 1800, () => loadGroupTape(DYNAMIC_GROUPS.map((g) => g.juntoId)));

export interface GroupOnEtf extends GroupDef { read: TapeRead }

/** Which pods and smart-money juntos have a live view on one benchmark, strongest coverage first. */
export async function groupsOnEtf(etf: string): Promise<GroupOnEtf[]> {
  const data = await getDynamicGroupTape();
  return DYNAMIC_GROUPS.map((g) => ({ ...g, read: readOn(etf, data.calls[g.juntoId] ?? [], data.tech, homeEtfs(g.label).includes(etf)) }))
    .filter((g) => g.read.lean)
    .sort((a, b) => Number(b.read.home) - Number(a.read.home) || b.read.voices - a.read.voices || b.read.names.length - a.read.names.length);
}

/** One junto's tape for its own page. Works for any junto; the home benchmarks come from its name. */
export async function juntoTape(juntoId: string, name: string) {
  const data = await loadGroupTape([juntoId]);
  const calls = data.calls[juntoId] ?? [];
  const label = DYNAMIC_GROUPS.find((g) => g.juntoId === juntoId)?.label ?? name;
  const reads = readGroup(calls, data.tech, homeEtfs(label)).filter((r) => r.home || r.lean).slice(0, 6);
  return {
    asOf: data.asOf,
    // A junto with no live calls anywhere has nothing to compare; don't show bare sector charts.
    reads: reads.some((r) => r.lean) ? reads.map((r) => ({ ...r, names: r.names.slice(0, 6) })) : [],
    against: namesAgainst(calls, data.tech).slice(0, 6),
    turns: recentTurns(calls, data.tech).slice(0, 6),
  };
}

/** Tape context for a dispatch written from one of the dynamic juntos; null for any other dispatch. */
export async function tapeForDispatch(juntoId: string | null | undefined): Promise<DispatchTape | null> {
  const g = DYNAMIC_GROUPS.find((x) => x.juntoId === juntoId);
  if (!g) return null;
  const data = await loadGroupTape([g.juntoId]);
  return dispatchTape(data.calls[g.juntoId] ?? [], data.tech, { label: g.label, noun: g.kind === 'pod' ? 'pod' : 'group', asOf: data.asOf });
}
