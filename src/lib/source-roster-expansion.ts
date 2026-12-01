// Weekly roster expansion: find Twitter accounts that our best sources keep endorsing
// (retweeting / mentioning) and start tracking the most consensus-backed ones.
//
// Voters ("trusted set") = Smart Money sources + sources with >=10 scored calls and positive
// avg alpha (reporters excluded). Signal = distinct trusted voters in the window who retweeted
// (weight 1) or @mentioned (0.5) the account. Quote-tweets are skipped: stance is unknowable
// without reading them. Cost guard: capped adds per run (each tracked source costs Apify pulls).
import { getSupabase } from '@/lib/db/client';
import { getSourceHitRates } from '@/lib/leaderboard';

export const EXPANSION = {
  windowDays: 30,
  minVoters: 2,        // distinct trusted sources
  minRetweetVoters: 2, // >=2 distinct retweeters: single RTs are mostly celebrity noise
  maxAdds: 5,
  trustedMinScored: 10,
};

export interface Candidate { handle: string; voters: string[]; rtVoters: number; score: number }
export interface ExpansionResult {
  trusted: string[]; scanned: number; candidates: Candidate[]; added: string[]; skipped: string[]; applied: boolean;
}

export async function expandSourceRoster(opts: { apply?: boolean; maxAdds?: number } = {}): Promise<ExpansionResult> {
  const sb = getSupabase();
  const rows = await getSourceHitRates(1);
  const trusted = rows.filter((r) => (r.is_smart_money || (r.scored >= EXPANSION.trustedMinScored && (r.avg_alpha_pct ?? -1) > 0)));
  const since = new Date(Date.now() - EXPANSION.windowDays * 86_400_000).toISOString();

  const tally = new Map<string, { rt: Set<string>; mt: Set<string> }>();
  let scanned = 0;
  for (const s of trusted) {
    const by = s.handle.toLowerCase();
    const { data } = await sb.from('content_twitter').select('raw_data').eq('source_id', s.source_id).gte('posted_at', since).limit(1500);
    for (const t of data || []) {
      scanned++;
      const r: any = (t as any).raw_data || {};
      const bump = (h: unknown, kind: 'rt' | 'mt') => {
        const k = String(h || '').toLowerCase().replace(/^@/, '');
        if (!k || k === by) return;
        const e = tally.get(k) || { rt: new Set<string>(), mt: new Set<string>() };
        e[kind].add(by); tally.set(k, e);
      };
      bump(r.retweeted_tweet?.author?.userName, 'rt');
      if (!r.retweeted_tweet) for (const m of r.entities?.user_mentions || []) bump(m.screen_name, 'mt');
    }
  }

  // Anything we already have a row for (tracked, untracked, or removed) is left alone — respects past decisions.
  const { data: existing } = await sb.from('sources').select('handle_or_url').eq('type', 'twitter');
  const have = new Set((existing || []).map((e: any) => String(e.handle_or_url).toLowerCase()));
  const trustedSet = new Set(trusted.map((t) => t.handle.toLowerCase()));

  const candidates: Candidate[] = [];
  for (const [handle, e] of tally) {
    if (have.has(handle) || trustedSet.has(handle)) continue;
    const voters = [...new Set([...e.rt, ...e.mt])];
    if (voters.length < EXPANSION.minVoters || e.rt.size < EXPANSION.minRetweetVoters) continue;
    candidates.push({ handle, voters, rtVoters: e.rt.size, score: e.rt.size + 0.5 * [...e.mt].filter((v) => !e.rt.has(v)).length });
  }
  candidates.sort((a, b) => b.score - a.score || b.voters.length - a.voters.length);

  const added: string[] = [];
  const skipped: string[] = [];
  const cap = opts.maxAdds ?? EXPANSION.maxAdds;
  for (const c of candidates) {
    if (added.length >= cap) { skipped.push(c.handle); continue; }
    if (opts.apply) {
      const { error } = await sb.from('sources').insert({
        handle_or_url: c.handle, type: 'twitter', is_active: true, is_tracked: true,
        metadata: { discovered_via: 'smart-money-consensus', voters: c.voters, discovered_at: new Date().toISOString() },
      });
      if (error) { skipped.push(c.handle); continue; }
    }
    added.push(c.handle);
  }
  return { trusted: trusted.map((t) => t.handle), scanned, candidates, added, skipped, applied: !!opts.apply };
}
