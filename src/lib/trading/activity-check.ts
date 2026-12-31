// Activity check for the weekly learnings regen (Jon, Dec 10 2026): the
// mandate should be fairly active — time in the market beats timing it. It
// must not force trades, but if a week went by with few entries the
// learnings doc has to explain why (starved input vs. filtered out, and by what).
import { getSupabase } from '@/lib/db/client';

export const ACTIVITY_WINDOW_DAYS = 7;
export const ACTIVITY_MIN_ENTRIES = 5; // per week; fewer = "barely traded"

// Collapse free-text decision reasons into buckets so counts are readable.
export function reasonBucket(decision: string, reason: string | null): string {
  const r = (reason || '').trim();
  if (decision !== 'skipped_guideline') return decision;
  if (/^catch-up candidate/.test(r)) return 'catch-up candidate (forwarded to decide)';
  if (/^catch-up stale/.test(r)) return 'code gate: catch-up stale (no roster open/add in 24h)';
  if (/past traders' (entry|latest add)/.test(r)) return 'code gate: chase (price ran past traders\' entry)';
  if (/below floor/.test(r)) return 'code gate: conviction below floor';
  if (/cooldown/.test(r)) return 'code gate: coin cooldown';
  if (/daily entry cap/.test(r)) return 'code gate: daily entry cap';
  if (/exposure cap/.test(r)) return 'code gate: exposure cap';
  if (/volume/.test(r)) return 'code gate: coin volume too low';
  if (/^gate: tape|dead|stop would need/.test(r)) return 'code gate: tape (thin/too volatile)';
  if (/^decide:/.test(r)) return `engine (LLM) rejected: ${r.slice(8, 90)}`;
  return `other: ${r.slice(0, 80)}`;
}

export function buildActivityBlock(entries: number, signals: { decision: string; decision_reason: string | null }[]): string {
  const counts = new Map<string, number>();
  for (const s of signals) {
    const b = reasonBucket(s.decision, s.decision_reason);
    counts.set(b, (counts.get(b) || 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  const quiet = entries < ACTIVITY_MIN_ENTRIES;
  return [
    `## Activity (last ${ACTIVITY_WINDOW_DAYS}d)`,
    `Entries taken: ${entries} (target: at least ${ACTIVITY_MIN_ENTRIES}/week). Signals logged: ${signals.length}.`,
    top.length ? 'Signal outcomes:\n' + top.map(([k, n]) => `- ${n}× ${k}`).join('\n') : 'No signals logged — the input feed was empty.',
    quiet
      ? `ACTIVITY GOAL MISSED. The owner wants this mandate fairly active: time in the market beats timing the market. Do not force trades, but include a section "## Activity check" that diagnoses why it barely traded: (a) starved input (few signals at all), (b) code gates (name which, with counts — the owner can change those), or (c) the engine's own lessons/judgement rejecting signals. If (c), loosen or drop the lessons responsible unless the shadow-ledger evidence clearly supports them; say exactly what you changed.`
      : `Activity goal met. Add a one-line "## Activity check" noting it.`,
  ].join('\n');
}

export async function loadActivityBlock(mandateId: string): Promise<string> {
  const since = new Date(Date.now() - ACTIVITY_WINDOW_DAYS * 86_400_000).toISOString();
  const sb = getSupabase();
  const [{ count }, { data: sigs }] = await Promise.all([
    sb.from('trades').select('id', { count: 'exact', head: true }).eq('mandate_id', mandateId).gte('created_at', since).in('status', ['open', 'submitted', 'closed', 'pending']),
    sb.from('trading_signals').select('decision, decision_reason').eq('mandate_id', mandateId).gte('tick_at', since).limit(2000),
  ]);
  return buildActivityBlock(count ?? 0, (sigs as any[]) || []);
}
