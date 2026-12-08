import { getSupabase } from '@/lib/db/client';
import { getTickerSummary } from '@/lib/db/ticker-reports';
import { isPositionActive } from '@/lib/position-freshness';
import { getStack } from './read';
import { PHASE_LABEL, PHASE_BLURB, PHASE_SCORE } from './phase';
import { MEME_LABEL, NARRATIVE_LABEL, crowdVsTape } from './sentiment';
import { canonicalTicker, isScoredInstrument, tickerQueryKeys } from '@/lib/instruments';

const pct = (x: number | null | undefined) => (x == null ? 'n/a' : `${x >= 0 ? '+' : ''}${x.toFixed(1)}%`);
const MAX_CALLS = 40;

/** Everything myjunto knows about one ticker, as plain text for an LLM prompt:
 *  tape (market→name phases), crowd reads, tracked analyst calls (reporters excluded),
 *  and the latest social summary. Returns null when there's nothing to ground on. */
export async function buildTickerContext(ticker: string): Promise<{ text: string; calls: number } | null> {
  const t = canonicalTicker(ticker);
  const keys = tickerQueryKeys(t);
  const supabase = getSupabase();
  const [stack, summary, posRes] = await Promise.all([
    getStack(t).catch(() => null),
    getTickerSummary(t).catch(() => null),
    keys.length
      ? supabase
          .from('source_positions')
          .select('source_id, stance, conviction, since, last_mentioned, note, target_price, entry_price, mark_return_pct, is_reaction')
          .in('ticker', keys)
          .order('last_mentioned', { ascending: false })
          .limit(200)
      : Promise.resolve({ data: [] as never[] }),
  ]);
  const pos = (posRes.data ?? []) as Array<{
    source_id: string; stance: string; conviction: number | null; since: string | null; last_mentioned: string | null;
    note: string | null; target_price: number | null; entry_price: number | null; mark_return_pct: number | null; is_reaction: boolean | null;
  }>;
  const ids = [...new Set(pos.map((p) => p.source_id))];
  const { data: srcs } = ids.length
    ? await supabase.from('sources').select('id, handle_or_url, is_reporter').in('id', ids)
    : { data: [] as Array<{ id: string; handle_or_url: string; is_reporter: boolean | null }> };
  const meta = new Map((srcs ?? []).map((s) => [s.id, s]));
  const calls = pos.filter((p) => isPositionActive(p) && !meta.get(p.source_id)?.is_reporter).slice(0, MAX_CALLS);

  const out: string[] = [`TICKER: $${t}`];
  if (stack?.self) {
    const m = stack.self.metrics;
    out.push(
      `\nTECHNICALS (price-only, as of ${stack.self.as_of}):`,
      `Phase: ${PHASE_LABEL[stack.self.phase]} — ${PHASE_BLURB[stack.self.phase]}${stack.self.phase_since ? ` (since ${stack.self.phase_since}${stack.self.prev_phase ? `, was ${PHASE_LABEL[stack.self.prev_phase]}` : ''})` : ''}`,
      `Close ${Number(m.close.toPrecision(6))}; vs 20d ${pct(m.d20)}, vs 50d ${pct(m.d50)}, vs 200d ${pct(m.d200)}; 50d slope ${pct(m.slope50)}/10 sessions; 1m ${pct(m.r20)}, 3m ${pct(m.r60)}; ${pct(m.offHigh)} off 1y high, ${pct(m.offLow)} above 1y low; typical 20-session move ${m.k?.toFixed(1)}%.`,
      `Stack (headwinds/tailwinds, weighted net ${stack.net ?? 'n/a'} on −2..+2):`,
      ...stack.tiers.map((x) =>
        x.row
          ? `  - ${x.tier}: ${x.label} (${x.ticker}) ${PHASE_LABEL[x.row.phase]}, vs 50d ${pct(x.row.metrics.d50)}`
          : x.tier === 'Narrative' && stack.narrative
            ? `  - Narrative: ${NARRATIVE_LABEL[stack.narrative.state]} (${stack.narrative.bulls} bull / ${stack.narrative.bears} bear of ${stack.narrative.live} analysts active in 30d)`
            : x.tier === 'Memetics' && stack.memetics
              ? `  - Attention: ${MEME_LABEL[stack.memetics.state]} (${stack.memetics.active7} analysts active in 7d of ${stack.memetics.active30} in 30d; ${stack.memetics.new7} new stances this week)`
              : `  - ${x.tier}: n/a`,
      ),
    );
    const split = crowdVsTape(stack.narrative, PHASE_SCORE[stack.self.phase], PHASE_LABEL[stack.self.phase]);
    if (split) out.push(`CROWD VS TAPE: ${split.text}`);
  } else if (stack?.insufficient) {
    out.push(`\nTECHNICALS: insufficient history.${stack.close != null ? ` Last price ${stack.close}.` : ''}`);
  } else {
    out.push('\nTECHNICALS: no daily trend read for this ticker.');
  }

  if (calls.length) {
    out.push(`\nTRACKED ANALYST CALLS (news/wire accounts excluded; newest first; ${calls.length} shown):`);
    for (const c of calls) {
      const h = meta.get(c.source_id)?.handle_or_url ?? 'unknown';
      const bits = [
        `@${h}: ${c.stance}${c.conviction ? ` ${c.conviction}/5` : ''}`,
        c.since ? `since ${c.since}` : '',
        c.last_mentioned ? `last restated ${c.last_mentioned}` : '',
        isScoredInstrument(t, c.since) && c.mark_return_pct != null ? `return since call ${pct(c.mark_return_pct)}` : '',
        c.target_price ? `target $${c.target_price}` : '',
        c.is_reaction ? 'flagged: called after the move (chased)' : '',
      ].filter(Boolean);
      out.push(`  - ${bits.join('; ')}${c.note ? ` — "${String(c.note).slice(0, 220)}"` : ''}`);
    }
  } else {
    out.push('\nTRACKED ANALYST CALLS: none.');
  }

  const s = summary as { summary?: string; updated_at?: string } | null;
  if (s?.summary) out.push(`\nRECENT SOCIAL SUMMARY${s.updated_at ? ` (${String(s.updated_at).slice(0, 10)})` : ''}:\n${String(s.summary).slice(0, 4000)}`);

  if (!stack?.self && !calls.length && !s?.summary) return null;
  return { text: out.join('\n'), calls: calls.length };
}
