// Connector (issue #174) — "what changed on these tickers since my last check".
//
// PRIVACY: connector code sees TICKERS ONLY. It must never accept, log or store
// positions, sizes, weights, cost basis, balances or account data, and must never
// import from src/lib/trading/** or read trading_* / broker_accounts (guarded by
// connector.test.ts). Stateless: the cursor encodes a timestamp, nothing per-user
// is stored.
import { getSupabase } from '@/lib/db/client';
import { getCachedSourceHitRates } from '@/lib/leaderboard';
import { getTickerRows, type TickerRow } from '@/lib/public-feed/tickers';

export const MAX_TICKERS = 50;
export const DEFAULT_DAYS = 7;
export const MAX_DAYS = 30;

/** Field names that describe a portfolio. Rejected loudly, never ignored. */
export const PORTFOLIO_FIELDS = ['qty', 'quantity', 'shares', 'size', 'weight', 'weights', 'value', 'market_value', 'cost_basis', 'basis', 'avg_cost', 'price_paid', 'balance', 'balances', 'account', 'account_id', 'positions', 'holdings', 'pnl'];

export class ConnectorInputError extends Error {}

/** Connector tools whose args describe what a person holds: log the ticker COUNT only. */
export const PRIVATE_ARG_TOOLS = new Set(['get_changes', 'get_tickers']);
export function loggableArgs(tool: string, args: any): unknown {
  if (!PRIVATE_ARG_TOOLS.has(tool)) return args;
  return { ticker_count: Array.isArray(args?.tickers) ? args.tickers.length : 0 };
}

/** Strict arg check: unknown fields are an error (with a privacy note for portfolio-shaped ones). */
export function assertAllowedArgs(args: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (args == null) return {};
  if (typeof args !== 'object' || Array.isArray(args)) throw new ConnectorInputError('arguments must be an object');
  const extra = Object.keys(args).filter((k) => !allowed.includes(k));
  if (extra.length) {
    const portfolio = extra.filter((k) => PORTFOLIO_FIELDS.includes(k.toLowerCase()));
    throw new ConnectorInputError(
      portfolio.length
        ? `myjunto only accepts ticker symbols — never position data. Remove: ${portfolio.join(', ')}${extra.length > portfolio.length ? ` (also unknown: ${extra.filter((k) => !portfolio.includes(k)).join(', ')})` : ''}.`
        : `Unknown argument(s): ${extra.join(', ')}. Allowed: ${allowed.join(', ')}.`,
    );
  }
  return args as Record<string, unknown>;
}

const SYMBOL_RE = /^[A-Z0-9][A-Z0-9.\-/]{0,14}$/;

/** Normalize a ticker list: strings only, uppercase, strip $, dedupe, ≤ max. */
export function normalizeTickers(v: unknown, max = MAX_TICKERS): string[] {
  if (!Array.isArray(v) || v.length === 0) throw new ConnectorInputError('tickers must be a non-empty array of symbols, e.g. ["NVDA","BTC"]');
  const out: string[] = [];
  for (const raw of v) {
    if (typeof raw !== 'string') throw new ConnectorInputError('tickers must be plain symbol strings — no objects, sizes or weights');
    const t = raw.trim().toUpperCase().replace(/^\$/, '');
    if (!SYMBOL_RE.test(t)) throw new ConnectorInputError(`"${raw}" is not a ticker symbol`);
    if (!out.includes(t)) out.push(t);
  }
  if (out.length > max) throw new ConnectorInputError(`at most ${max} tickers per call (got ${out.length}) — split into batches`);
  return out;
}

const CURSOR_PREFIX = 'mjc1.';
export function encodeCursor(iso: string): string {
  return CURSOR_PREFIX + Buffer.from(iso, 'utf8').toString('base64url');
}
export function decodeCursor(c: string): string {
  if (typeof c !== 'string' || !c.startsWith(CURSOR_PREFIX)) throw new ConnectorInputError('invalid cursor — pass the next_cursor from a previous get_changes call');
  const iso = Buffer.from(c.slice(CURSOR_PREFIX.length), 'base64url').toString('utf8');
  if (Number.isNaN(Date.parse(iso))) throw new ConnectorInputError('invalid cursor');
  return iso;
}

/** Resolve the [from, to] window. Default 7 days back; window capped at 30 days. */
export function resolveWindow(a: { since?: unknown; cursor?: unknown; until?: unknown }, now = new Date()): { from: string; to: string } {
  if (a.since != null && a.cursor != null) throw new ConnectorInputError('pass either since or cursor, not both');
  const to = a.until != null ? String(a.until) : now.toISOString();
  if (Number.isNaN(Date.parse(to))) throw new ConnectorInputError('until must be an ISO timestamp');
  let from: string;
  if (a.cursor != null) from = decodeCursor(String(a.cursor));
  else if (a.since != null) {
    from = String(a.since);
    if (Number.isNaN(Date.parse(from))) throw new ConnectorInputError('since must be an ISO date/timestamp, e.g. 2026-12-01 or 2026-12-01T14:00:00Z');
  } else from = new Date(Date.parse(to) - DEFAULT_DAYS * 864e5).toISOString();
  const fromMs = Date.parse(from), toMs = Date.parse(to);
  if (fromMs >= toMs) throw new ConnectorInputError('since must be before until/now');
  if (toMs - fromMs > MAX_DAYS * 864e5 + 1000) throw new ConnectorInputError(`window is at most ${MAX_DAYS} days — use a later since`);
  return { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() };
}

export type ChangeEvent =
  | { type: 'phase_change'; date: string; from_phase: string | null; to_phase: string }
  | { type: 'new_call'; date: string; voice: string; stance: string; conviction: number | null; smart_money: boolean; note: string | null }
  | { type: 'stance_flip'; date: string; voice: string; from_stance: string; to_stance: string; smart_money: boolean; closed_return_pct: number | null }
  | { type: 'call_closed'; date: string; voice: string; stance: string; reason: string; outcome: string; return_pct: number | null; alpha_pct: number | null; smart_money: boolean };

export interface TickerChanges {
  ticker: string;
  tracked: boolean;
  phase?: string | null;
  crowd?: string;
  summary?: string;
  changes?: ChangeEvent[];
}

type Pos = { source_id: string; ticker: string; stance: string; since: string; conviction: number | null; note: string | null; created_at?: string | null };
type Out = { source_id: string; ticker: string; stance: string; exit_date: string; close_reason: string; outcome: string; return_pct: number | null; alpha_pct: number | null };
type Turn = { ticker: string; from_phase: string | null; to_phase: string; as_of: string; created_at?: string | null };

/**
 * Keep only what became KNOWN inside (from, to], so a cursor never repeats events.
 * Call dates (`since`, `as_of`) are day-granular, so we filter on when we learned it:
 *   phase turn → created_at; closed call → exit_date;
 *   new/flipped call → max(row created_at, latest close/flip of the same voice+ticker),
 *   floored at the call date (a reopened row's created_at can be months old).
 */
export function filterKnownInWindow(from: string, to: string, turns: Turn[], positions: Pos[], closed: Out[]) {
  const f = Date.parse(from), t = Date.parse(to);
  const inW = (iso: string | null | undefined) => { const x = iso ? Date.parse(iso) : NaN; return x > f && x <= t; };
  const lastClose = new Map<string, number>();
  for (const o of closed) {
    const k = `${o.source_id}|${o.ticker}`, x = Date.parse(o.exit_date);
    if (x <= t && x > (lastClose.get(k) ?? -Infinity)) lastClose.set(k, x);
  }
  const knownAt = (p: Pos) => Math.max(Date.parse(p.created_at ?? '') || 0, lastClose.get(`${p.source_id}|${p.ticker}`) ?? 0, Date.parse(`${p.since}T00:00:00Z`));
  return {
    turns: turns.filter((x) => inW(x.created_at ?? `${x.as_of}T23:59:59Z`)),
    positions: positions.filter((p) => { const k = knownAt(p); return k > f && k <= t; }),
    closed: closed.filter((o) => inW(o.exit_date)),
  };
}

function crowdOf(s: TickerRow['social'] | undefined): string {
  if (!s || s.bull + s.bear < 3) return 'quiet';
  const n = s.net ?? 0;
  return n >= 1 / 3 ? 'bullish' : n <= -1 / 3 ? 'bearish' : 'split';
}
const r1 = (x: number | null) => (x == null ? null : Math.round(x * 10) / 10);

/** Pure assembly (exported for tests): events per ticker, newest first, plus a one-line summary. */
export function assembleChanges(input: {
  tickers: string[];
  rows: Map<string, TickerRow>;
  turns: Turn[];
  newPositions: Pos[];
  closed: Out[];
  handles: Map<string, { handle: string; reporter: boolean }>;
  smart: Set<string>;
  tracked: Set<string>;
}): TickerChanges[] {
  const { rows, handles, smart } = input;
  const voice = (id: string) => handles.get(id);
  return input.tickers.map((t) => {
    const row = rows.get(t);
    if (!row && !input.tracked.has(t)) return { ticker: t, tracked: false };
    const ev: ChangeEvent[] = [];
    for (const x of input.turns) if (x.ticker === t) ev.push({ type: 'phase_change', date: x.as_of, from_phase: x.from_phase, to_phase: x.to_phase });
    const flips = new Map<string, Out>(); // source → the call that was closed by a flip
    for (const o of input.closed) {
      if (o.ticker !== t) continue;
      const v = voice(o.source_id);
      if (!v || v.reporter) continue;
      if (o.close_reason === 'flip') { flips.set(o.source_id, o); continue; }
      ev.push({ type: 'call_closed', date: o.exit_date.slice(0, 10), voice: v.handle, stance: o.stance, reason: o.close_reason, outcome: o.outcome, return_pct: r1(o.return_pct), alpha_pct: r1(o.alpha_pct), smart_money: smart.has(o.source_id) });
    }
    for (const p of input.newPositions) {
      if (p.ticker !== t) continue;
      const v = voice(p.source_id);
      if (!v || v.reporter) continue;
      const f = flips.get(p.source_id);
      if (f && f.stance !== p.stance) {
        flips.delete(p.source_id);
        ev.push({ type: 'stance_flip', date: p.since, voice: v.handle, from_stance: f.stance, to_stance: p.stance, smart_money: smart.has(p.source_id), closed_return_pct: r1(f.return_pct) });
      } else {
        ev.push({ type: 'new_call', date: p.since, voice: v.handle, stance: p.stance, conviction: p.conviction, smart_money: smart.has(p.source_id), note: p.note ? p.note.slice(0, 200) : null });
      }
    }
    // A flip whose replacement position isn't in the window still closed a call.
    for (const [sid, o] of flips) {
      const v = voice(sid)!;
      ev.push({ type: 'call_closed', date: o.exit_date.slice(0, 10), voice: v.handle, stance: o.stance, reason: 'flip', outcome: o.outcome, return_pct: r1(o.return_pct), alpha_pct: r1(o.alpha_pct), smart_money: smart.has(sid) });
    }
    ev.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.type.localeCompare(b.type)));
    return { ticker: t, tracked: true, phase: row?.phase ?? null, crowd: crowdOf(row?.social), summary: summarize(row, ev), changes: ev };
  });
}

function summarize(row: TickerRow | undefined, ev: ChangeEvent[]): string {
  if (!ev.length) return `No changes. Phase ${row?.phase ?? 'n/a'}, crowd ${crowdOf(row?.social)}.`;
  const parts: string[] = [];
  const turn = ev.find((e) => e.type === 'phase_change') as Extract<ChangeEvent, { type: 'phase_change' }> | undefined;
  if (turn) parts.push(`phase turned ${turn.from_phase ?? '?'} → ${turn.to_phase}`);
  const calls = ev.filter((e) => e.type === 'new_call') as Extract<ChangeEvent, { type: 'new_call' }>[];
  if (calls.length) {
    const by = new Map<string, number>();
    for (const c of calls) by.set(c.stance, (by.get(c.stance) ?? 0) + 1);
    const mix = [...by].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${k}`).join(', ');
    parts.push(`${calls.length} new call${calls.length > 1 ? 's' : ''} (${mix}${calls.some((c) => c.smart_money) ? '; incl. smart money' : ''})`);
  }
  const flips = ev.filter((e) => e.type === 'stance_flip').length;
  if (flips) parts.push(`${flips} voice${flips > 1 ? 's' : ''} flipped`);
  const closed = ev.filter((e) => e.type === 'call_closed').length;
  if (closed) parts.push(`${closed} call${closed > 1 ? 's' : ''} closed`);
  return `${parts.join('; ')}. Crowd now ${crowdOf(row?.social)}.`;
}

async function fetchAll<T>(build: (from: number) => any): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < 20_000; from += 1000) {
    const { data, error } = await build(from);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as T[]));
    if ((data ?? []).length < 1000) break;
  }
  return out;
}

export const GET_CHANGES_ARGS = ['tickers', 'since', 'cursor', 'until'] as const;

export async function getChanges(rawArgs: unknown, now = new Date()) {
  const a = assertAllowedArgs(rawArgs, GET_CHANGES_ARGS);
  const tickers = normalizeTickers(a.tickers);
  const { from, to } = resolveWindow(a, now);
  // Day-granular supersets (a day of slack before `from`), then exact filtering below.
  const fromDay = new Date(Date.parse(from) - 864e5).toISOString().slice(0, 10), toDay = to.slice(0, 10);
  const sb = getSupabase();
  const [allRows, turnsRaw, posRaw, closedRaw, hits] = await Promise.all([
    getTickerRows(),
    fetchAll<Turn>((o) => sb.from('ticker_phase_changes').select('ticker, from_phase, to_phase, as_of, created_at').in('ticker', tickers).gte('as_of', fromDay).lte('as_of', toDay).order('as_of').range(o, o + 999)),
    // "since" is a call date; calls dated on the window's start day count.
    fetchAll<Pos>((o) => sb.from('source_positions').select('source_id, ticker, stance, since, conviction, note, created_at').in('ticker', tickers).gte('since', fromDay).lte('since', toDay).order('since').range(o, o + 999)),
    fetchAll<Out>((o) => sb.from('source_call_outcomes').select('source_id, ticker, stance, exit_date, close_reason, outcome, return_pct, alpha_pct').in('ticker', tickers).gte('exit_date', fromDay).lte('exit_date', to).order('exit_date').range(o, o + 999)),
    getCachedSourceHitRates(1).catch(() => [] as any[]),
  ]);
  const { turns, positions: newPositions, closed } = filterKnownInWindow(from, to, turnsRaw, posRaw, closedRaw);
  const ids = [...new Set([...newPositions.map((p) => p.source_id), ...closed.map((o) => o.source_id)])];
  const handles = new Map<string, { handle: string; reporter: boolean }>();
  for (let i = 0; i < ids.length; i += 300) {
    const { data, error } = await sb.from('sources').select('id, handle_or_url, is_reporter').in('id', ids.slice(i, i + 300));
    if (error) throw new Error(error.message);
    for (const s of (data ?? []) as any[]) if (s.handle_or_url) handles.set(s.id, { handle: String(s.handle_or_url).replace(/^@/, ''), reporter: !!s.is_reporter });
  }
  // Tracked = in the ticker universe, or any voice has ever called it.
  const rows = new Map(allRows.filter((r) => tickers.includes(r.ticker)).map((r) => [r.ticker, r]));
  const tracked = new Set<string>([...posRaw.map((p) => p.ticker), ...closedRaw.map((o) => o.ticker)]);
  const missing = tickers.filter((t) => !rows.has(t) && !tracked.has(t));
  if (missing.length) {
    const { data } = await sb.from('source_positions').select('ticker').in('ticker', missing).limit(1000);
    for (const r of (data ?? []) as any[]) tracked.add(r.ticker);
  }
  const smart = new Set((hits as any[]).filter((h) => h.is_smart_money).map((h) => h.source_id));
  const results = assembleChanges({ tickers, rows, turns, newPositions, closed, handles, smart, tracked });
  return {
    since: from,
    as_of: to,
    next_cursor: encodeCursor(to),
    tickers: results,
    note: 'Descriptive signal only — what tracked voices and price trends did. Not advice.',
  };
}
