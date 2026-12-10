/**
 * Backfill for the Dec 10 2026 entry/instrument-mismatch bug. Closed calls
 * whose stored entry_price disagrees with the signal-day close of the same
 * price series by >50% (e.g. CAKE token vs CAKE stock, ETHA 14.22 vs ~25) get
 * entry/return/outcome/alpha recomputed. Only rows with |return| > 40% are
 * checked (a mismatch always shows up as a huge return). Both entry AND exit
 * are re-read from today's series: the stored exit may predate a later split,
 * so mixing it with today's (split-adjusted) history would be inconsistent.
 * Dry run by default.
 *   npx tsx scripts/fix-entry-mismatch.ts [--apply]
 */
import { createClient } from '@supabase/supabase-js';
import { fetchEntryContext, reconcileEntry } from '../src/lib/prices';

const sb = createClient(process.env.JUNTO_SUPABASE_URL!, process.env.JUNTO_SUPABASE_SERVICE_KEY!);
const APPLY = process.argv.includes('--apply');
const outcomeOf = (r: number | null, dir: boolean) => (r == null || !dir ? 'unscored' : r > 0.5 ? 'win' : r < -0.5 ? 'loss' : 'flat');

async function main() {
  const rows: any[] = [];
  for (const [col, op] of [['return_pct', 'gt'], ['return_pct', 'lt']] as const) {
    for (let from = 0; ; from += 1000) {
      const q = sb.from('source_call_outcomes').select('id, ticker, stance, entry_date, exit_date, entry_price, exit_price, return_pct, benchmark_return_pct, outcome').not('exit_price', 'is', null);
      const { data, error } = await (op === 'gt' ? q.gt(col, 40) : q.lt(col, -40)).range(from, from + 999);
      if (error) throw error;
      rows.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
  }
  let fixed = 0;
  for (const r of rows) {
    const sign = r.stance === 'bullish' ? 1 : r.stance === 'bearish' ? -1 : 0;
    if (!sign || !r.entry_date) continue;
    const ctx = await fetchEntryContext(r.ticker, r.entry_date).catch(() => null);
    const { entry, repriced } = reconcileEntry(r.entry_price, ctx?.entry ?? null);
    if (!repriced || !entry || !r.exit_date) continue;
    const exitCtx = await fetchEntryContext(r.ticker, r.exit_date).catch(() => null);
    const exit = exitCtx?.entry;
    if (!exit) continue;
    const ret = ((exit - entry) / entry) * 100 * sign;
    const alpha = r.benchmark_return_pct != null ? ret - r.benchmark_return_pct : null;
    fixed++;
    console.log(`${r.ticker} ${r.stance} ${String(r.entry_date).slice(0, 10)} entry ${r.entry_price}→${entry.toFixed(2)} exit ${r.exit_price}→${exit.toFixed(2)} ret ${r.return_pct?.toFixed(1)}→${ret.toFixed(1)} ${r.outcome}→${outcomeOf(ret, true)}`);
    if (APPLY) {
      const { error } = await sb.from('source_call_outcomes').update({ entry_price: entry, exit_price: exit, return_pct: ret, alpha_pct: alpha, outcome: outcomeOf(ret, true) }).eq('id', r.id);
      if (error) console.error('  update failed', error.message);
    }
  }
  console.log(`checked=${rows.length} repriced=${fixed} ${APPLY ? '(APPLIED)' : '(DRY RUN)'}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
